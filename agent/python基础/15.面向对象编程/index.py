# 面向对象编程 Object Oriented Programming 简称OOP，是一种程序设计思想

# 在Python中，所有数据类型都可以视为对象，当然也可以自定义对象。自定义的对象数据类型就是面向对象中的类（Class）的概念。

# 我们以一个例子来说明面向过程和面向对象在程序流程上的不同之处。

# 假设我们要处理学生的成绩表，为了表示一个学生的成绩，面向过程的程序可以用一个dict表示：

std1 = {'name': 'Michael', 'score': 98}
std2 = {'name': 'Bob', 'score': 81}

# 现在，打印学生的成绩表，可以用一个函数打印：
def print_score(std):
    print('%s: %s' % (std['name'], std['score']))
    

print_score(std1)
print_score(std2)

# 如果采用面向对象的程序设计思想，我们首选思考的不是程序的执行流程，而是Student这种数据类型应该被视为一个对象，这个对象拥有name和score这两个属性（Property）。
# 如果要打印一个学生的成绩，首先必须创建出这个学生对应的对象，然后，给对象发一个print_score消息，让对象自己把自己的数据打印出来。

class Student(object):
    def __init__(self, name, score):
        self.name = name
        self.score = score

    def print_score(self):
        print('%s: %s' % (self.name, self.score))

# 给对象发消息实际上就是调用对象对应的关联函数，我们称之为对象的方法（Method）。面向对象的程序写出来就像这样：

bar = Student('Barack', 90)
bar.print_score()
lisa = Student('Lisa', 85)
lisa.print_score()

# class相当于类，而一个个学生相当于这个类的实例 Instance，面向对象的程序设计思想是将数据和处理数据的函数结合起来，封装到一个“类”里面，从而创建出一个个“对象”，每个对象都拥有相同的方法，但各自的数据可能不同。