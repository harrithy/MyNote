"""
Author: harrio
Date: 2026-12-03 16:53:50
LastEditors: harrio
LastEditTime: 2026-12-03 16:55:04
Description:
"""

# 继承和多态

# 当我们定义一个class的时候，可以从某个现有的class继承，新的class称为子类（Subclass），而被继承的class称为基类、父类或超类（Base class、Super class）。


class Animal:
    def run(self): # self参数是必须的，表示实例本身
        print("Animal is running...")


# Dog类继承自Animal类，Dog就是Animal的子类。子类获得了父类的所有功能。
class Dog(Animal):
    def run(self):
        print("Dog is running...")

qiaoba = Dog()
qiaoba.run()  # 输出结果为 Dog is running...
# 这里的run()方法覆盖了父类Animal的run()方法，这就是继承的一个好处：子类可以根据需要对父类的方法进行改写。，这个就是多态的体现：对不同的对象调用相同的run()方法，产生不同的行为。

class Tortoise(Animal):
    def run(self):
        print("Tortoise is running slowly...")
        
class Car:
    def run(self):
        print("Car is running...")
        
def run_twice(animal):
    animal.run()
    animal.run()


run_twice(Dog())  # 输出结果为 Dog is running...
run_twice(Tortoise())  # 输出结果为 Tortoise is running slowly...
run_twice(Car())  # 输出结果为 Car is running...

# 多态的好处就是，当我们需要传入Dog、Cat、Tortoise……时，我们只需要接收Animal类型就可以了，因为Dog、Cat、Tortoise……都是Animal类型，然后，按照Animal类型进行操作即可。
# 由于Animal类型有run()方法，因此，传入的任意类型，只要是Animal类或者子类，就会自动调用实际类型的run()方法，这就是多态的意思：
# 对于一个变量，我们只需要知道它是Animal类型，无需确切地知道它的子类型，就可以放心地调用run()方法，
# 而具体调用的run()方法是作用在Animal、Dog、Cat还是Tortoise对象上，由运行时该对象的确切类型决定，这就是多态真正的威力：调用方只管调用，不管细节，而当我们新增一种Animal的子类时，只要确保run()方法编写正确，不用管原来的代码是如何调用的。
# 这就是著名的“开闭”原则：
# 对扩展开放：允许新增Animal子类；
# 对修改封闭：不需要修改依赖Animal类型的run_twice()等函数。
# Python 根本不在乎 Car 是不是 Animal 的子类——运行到 x.run() 时，它只看一眼：“你身上有没有 run() 方法？有就行，直接跑！”（如果没有，跑到那一行才报 AttributeError）。
# 这就是动态语言的“鸭子类型”，它并不要求严格的继承体系，一个对象只要“看起来像鸭子，走起路来像鸭子”，那它就可以被看做是鸭子。
# Python的“file-like object“就是一种鸭子类型。